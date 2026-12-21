from __future__ import annotations

import argparse
from collections import Counter, defaultdict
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


def resolve_private_directory(private_dir: Path, site_root: Path | None) -> Path:
    private_dir = private_dir.resolve(strict=True)
    if not private_dir.is_dir() or (site_root is not None and (
        not site_root.is_dir() or private_dir.is_relative_to(site_root) or site_root.is_relative_to(private_dir)
    )):
        raise PublishError("private_directory_invalid")
    if os.name == "posix" and stat.S_IMODE(private_dir.stat().st_mode) & 0o077:
        raise PublishError("private_directory_permissions")
    return private_dir


def publication_paths(target: Path, private_dir: Path, site_root: Path) -> tuple[Path, Path]:
    site_root = site_root.resolve(strict=True)
    private_dir = resolve_private_directory(private_dir, site_root)
    if not target.is_absolute() or target.suffix.lower() != ".xml" or target.resolve().is_relative_to(private_dir):
        raise PublishError("destination_must_be_existing_xml")
    return private_dir, site_root


def run(source_url: str, target: Path, private_dir: Path, site_root: Path, publish: bool, byte_limit: int) -> dict:
    private_dir, _ = publication_paths(target, private_dir, site_root)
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


def phone_value(value: str) -> str:
    number = re.sub(r"[\s().-]", "", value)
    if re.fullmatch(r"\+?[0-9]+", number) is None:
        raise PublishError("comparison_phone_invalid")
    return number


def phone_key(value: str) -> str:
    number = phone_value(value)
    if re.fullmatch(r"(?:8|\+?7)[0-9]{10}", number):
        return "7" + number[-10:]
    return number


def contact_record(name: str, phones, location: str) -> dict:
    name = (name or "").strip()
    phones = list(phones)
    if not name:
        raise PublishError(f"comparison_contact_incomplete:{location}")
    try:
        keys = sorted({phone_key(phone) for phone in phones})
    except PublishError:
        raise PublishError(f"comparison_phone_invalid:{location}") from None
    return dict(name=name, phones=phones, keys=keys, location=location)


def excel_phone(value, location: str) -> str:
    if isinstance(value, str):
        return value.strip()
    if type(value) is int or (type(value) is float and value.is_integer()):
        return str(int(value))
    if value is None:
        return ""
    raise PublishError(f"excel_phone_must_be_text_or_integer:{location}")


def spreadsheet_contacts(data: bytes, sheet_name: str, header_row: int, name_column: str, phone_columns: list[str], limit: int) -> list[dict]:
    try:
        from openpyxl import load_workbook
    except ImportError:
        raise PublishError("comparison_requires_openpyxl") from None
    if header_row < 1 or name_column in phone_columns or len(set(phone_columns)) != len(phone_columns):
        raise PublishError("excel_columns_invalid")
    try:
        with ZipFile(BytesIO(data)) as package:
            if sum(part.file_size for part in package.infolist()) > limit * 16:
                raise PublishError("excel_uncompressed_too_large")
        workbook = load_workbook(BytesIO(data), read_only=True, keep_links=False)
    except (BadZipFile, KeyError, ValueError, ET.ParseError):
        raise PublishError("excel_open_failed") from None
    try:
        if sheet_name not in workbook.sheetnames:
            raise PublishError("excel_sheet_not_found")
        sheet = workbook[sheet_name]
        if not hasattr(sheet, "iter_rows"):
            raise PublishError("excel_sheet_invalid")
        rows = sheet.iter_rows(min_row=header_row)
        header = [cell.value.strip() if isinstance(cell.value, str) else None for cell in next(rows, ())]
        columns = [name_column, *phone_columns]
        if any(header.count(column) != 1 for column in columns):
            raise PublishError("excel_column_missing_or_repeated")
        name_index, *phone_indices = [header.index(column) for column in columns]
        records = []
        for row_number, row in enumerate(rows, header_row + 1):
            location = f"excel:{row_number}"
            if not row:
                continue
            if max(name_index, *phone_indices) >= len(row):
                raise PublishError(f"excel_row_incomplete:{location}")
            name = row[name_index].value
            cells = [row[index] for index in phone_indices]
            if any(cell.data_type == "f" for cell in [row[name_index], *cells]):
                raise PublishError(f"excel_formula_requires_values:{location}")
            phones = [phone for cell in cells if (phone := excel_phone(cell.value, location))]
            if name is None and not phones:
                continue
            if not isinstance(name, str):
                raise PublishError(f"excel_name_invalid:{location}")
            records.append(contact_record(name, phones, location))
        return records
    finally:
        workbook.close()


def xml_contacts(root: ET.Element, source: str) -> list[dict]:
    records = []
    if root.tag == "YealinkIPPhoneBook":
        menus = root.findall("Menu")
        if not menus or any(child.tag not in {"Title", "Menu"} for child in root):
            raise PublishError(f"comparison_xml_schema_unknown:{source}")
        for group_number, menu in enumerate(menus, 1):
            book = ET.Element("YealinkIPPhoneBook")
            book.append(menu)
            book_menu(book, f"comparison_xml_schema_unknown:{source}")
            for row_number, row in enumerate(menu, 1):
                phones = (row.get(field) for field in PHONE_FIELDS if row.get(field))
                records.append(contact_record(row.get("Name"), phones, f"{source}:{group_number}:{row_number}"))
    elif root.tag == "YealinkIPPhoneDirectory":
        for row_number, row in enumerate(root.findall("DirectoryEntry"), 1):
            phones = (field.text or "" for field in row.findall("Telephone"))
            records.append(contact_record(row.findtext("Name"), phones, f"{source}:{row_number}"))
    else:
        raise PublishError(f"comparison_xml_schema_unknown:{source}")
    return records


def contact_key(record: dict) -> tuple:
    return " ".join(record["name"].casefold().split()), tuple(record["keys"])


def contact_indexes(records: list[dict]) -> tuple[dict, dict, dict]:
    exact, names, numbers = defaultdict(list), defaultdict(list), defaultdict(list)
    for index, record in enumerate(records):
        name, keys = contact_key(record)
        exact[name, keys].append(index)
        names[name].append(index)
        for key in keys:
            numbers[key].append(index)
    return exact, names, numbers


def linked_examples(name: str, keys: tuple, names: dict, numbers: dict, limit: int) -> list[int]:
    examples = set(names.get(name, ())[:limit])
    for key in keys:
        if len(examples) >= limit:
            break
        examples.update(numbers.get(key, ())[:limit])
    return sorted(examples)[:limit]


def compare_contacts(before: list[dict], after: list[dict]) -> dict:
    previous, previous_names, previous_numbers = contact_indexes(before)
    current, current_names, current_numbers = contact_indexes(after)
    report = dict(matches=[], representationChanged=[], changed=[], added=[], removed=[], ambiguous=[])
    for index, record in enumerate(before):
        name, keys = contact_key(record)
        if (name, keys) in current:
            next_index = current[name, keys][0]
            pair = dict(before=index, after=next_index)
            report["matches"].append(pair)
            if (record["name"], record["phones"]) != (after[next_index]["name"], after[next_index]["phones"]):
                report["representationChanged"].append(pair)
            continue
        links = linked_examples(name, keys, current_names, current_numbers, 10)
        if not links:
            report["removed"].append(index)
            continue
        if len(links) == 1:
            next_index = links[0]
            next_name, next_keys = contact_key(after[next_index])
            reverse = linked_examples(next_name, next_keys, previous_names, previous_numbers, 2)
            if reverse == [index] and (next_name, next_keys) not in previous:
                report["changed"].append(dict(before=index, after=next_index))
                continue
        report["ambiguous"].append(dict(before=index, candidateExamples=links))
    for index, record in enumerate(after):
        name, keys = contact_key(record)
        if name not in previous_names and not any(key in previous_numbers for key in keys):
            report["added"].append(index)
    retained_keys = set(current_numbers)
    report["lostPhones"] = []
    for index, record in enumerate(before):
        lost = sorted(set(record["keys"]) - retained_keys)
        if lost:
            report["lostPhones"].append(dict(before=index, keys=lost))
    report["missingNormalizedRows"] = [index for index, record in enumerate(before) if contact_key(record) not in current]
    return report


def duplicate_contacts(records: list[dict]) -> dict:
    exact, names, numbers = contact_indexes(records)
    return dict(
        identical=[indices for indices in exact.values() if len(indices) > 1],
        sameName=[indices for indices in names.values() if len(indices) > 1],
        samePhone=[dict(key=key, rows=indices) for key, indices in numbers.items() if len(indices) > 1],
    )


def candidate_phones(record: dict, use_aliases: bool, current_phones: dict) -> list[str]:
    phones = []
    for original in record["phones"]:
        key = phone_key(original)
        if use_aliases and re.fullmatch(r"7[0-9]{10}", key):
            phones.extend(("8" + key[1:], "+" + key))
        else:
            phones.extend(current_phones.get(key) or (phone_value(original),))
    return list(dict.fromkeys(phones))


def render_candidate(root: ET.Element, menu: ET.Element | None, records: list[dict], existing: list[dict], use_aliases: bool) -> bytes:
    current_phones = defaultdict(dict)
    for record in existing:
        known = current_phones[contact_key(record)]
        for number in record["phones"]:
            known.setdefault(phone_key(number), []).append(phone_value(number))
    photos = {}
    if menu is not None:
        known_attributes = {"Name", "default_photo", *PHONE_FIELDS}
        if any(set(row.attrib) - known_attributes for row in menu):
            raise PublishError("comparison_destination_unit_fields_unknown")
        for record, row in zip(existing, menu):
            photos.setdefault(contact_key(record), row.get("default_photo", "Resource:"))
    target = menu if menu is not None else root
    target[:] = [] if menu is not None else root.findall("Title")
    for record in records:
        phones = candidate_phones(record, use_aliases, current_phones.get(contact_key(record), {}))
        if menu is not None:
            if len(phones) > len(PHONE_FIELDS):
                raise PublishError(f"comparison_candidate_phone_slots_exceeded:{record['location']}")
            attributes = {"Name": record["name"]}
            attributes.update({field: phones[index] if index < len(phones) else "" for index, field in enumerate(PHONE_FIELDS)})
            attributes["default_photo"] = photos.get(contact_key(record), "Resource:")
            ET.SubElement(menu, "Unit", attributes)
        else:
            entry = ET.SubElement(root, "DirectoryEntry")
            ET.SubElement(entry, "Name").text = record["name"]
            for phone in phones:
                ET.SubElement(entry, "Telephone").text = phone
    ET.indent(root)
    return ET.tostring(root, encoding="utf-8", xml_declaration=True) + b"\n"


def reconcile(args: argparse.Namespace) -> dict:
    site_root = args.site_root.resolve(strict=True) if args.site_root else None
    private_dir = resolve_private_directory(args.private_dir, site_root)
    output_dir = args.output_dir.resolve()
    if not output_dir.is_relative_to(private_dir) or output_dir == private_dir:
        raise PublishError("comparison_output_must_be_inside_private_directory")
    inputs = {
        name: read_destination(path, args.max_bytes)[0]
        for name, path in (("excel", args.excel), ("current", args.target), ("crm", args.crm_xml))
    }
    root, menu = destination_layout(inputs["current"])
    current = xml_contacts(root, "current")
    crm_root = parse_book(inputs["crm"], "comparison_crm_xml_invalid")
    if crm_root.tag == "YealinkIPPhoneDirectory":
        destination_layout(inputs["crm"])
    crm = xml_contacts(crm_root, "crm")
    excel = spreadsheet_contacts(inputs["excel"], args.sheet, args.header_row, args.name_column,
                                 args.phone_column, args.max_bytes)
    records = dict(excel=excel, current=current, crm=crm)
    selected = [record for record in records[args.candidate_source] if record["phones"]]
    if not selected:
        raise PublishError("comparison_candidate_empty")
    candidate = render_candidate(root, menu, selected, current, args.dual_ru_numbers)
    if len(candidate) > args.max_bytes:
        raise PublishError("replacement_too_large")
    candidate_root, _ = destination_layout(candidate)
    records["candidate"] = xml_contacts(candidate_root, "candidate")
    comparisons = dict(currentToExcel=compare_contacts(current, excel),
                       currentToCrm=compare_contacts(current, crm),
                       excelToCrm=compare_contacts(excel, crm),
                       currentToCandidate=compare_contacts(current, records["candidate"]))
    duplicates = {name: duplicate_contacts(rows) for name, rows in records.items()}
    comparison_counts = {}
    for name, result in comparisons.items():
        comparison_counts[name] = {kind: len(items) for kind, items in result.items()}
        comparison_counts[name]["lostUniquePhones"] = len({
            key for row in result["lostPhones"] for key in row["keys"]
        })
    metadata = dict(
        status="compared", format=root.tag, candidateSource=args.candidate_source, dualRuNumbers=args.dual_ru_numbers,
        counts={name: len(rows) for name, rows in records.items()},
        withoutPhones={name: sum(not row["phones"] for row in rows) for name, rows in records.items()},
        comparisons=comparison_counts,
        duplicates={name: {kind: len(items) for kind, items in result.items()} for name, result in duplicates.items()},
        previousSha256=hashlib.sha256(inputs["current"]).hexdigest(),
        sha256=hashlib.sha256(candidate).hexdigest(),
        excelSha256=hashlib.sha256(inputs["excel"]).hexdigest(), crmSha256=hashlib.sha256(inputs["crm"]).hexdigest(),
    )
    output_dir.mkdir(mode=0o700)
    atomic_write(output_dir / "previous-book.xml", inputs["current"])
    atomic_write(output_dir / "candidate-book.xml", candidate)
    atomic_write(output_dir / "comparison-summary.json", (json.dumps(metadata, indent=2) + "\n").encode("utf-8"))
    details = dict(metadata=metadata, records=records, comparisons=comparisons, duplicates=duplicates)
    atomic_write(output_dir / "comparison.private.json",
                 (json.dumps(details, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return metadata


def apply_snapshot(args: argparse.Namespace) -> dict:
    private_dir, site_root = publication_paths(args.target, args.private_dir, args.site_root)
    if not args.target.resolve().is_relative_to(site_root) or not args.snapshot.resolve().is_relative_to(private_dir):
        raise PublishError("snapshot_or_target_outside_expected_directory")
    if any(re.fullmatch(r"[a-f0-9]{64}", digest) is None for digest in (args.expected_current, args.expected_snapshot)):
        raise PublishError("snapshot_sha256_invalid")
    with publish_lock(private_dir):
        current, info = read_destination(args.target, args.max_bytes)
        snapshot, _ = read_destination(args.snapshot, args.max_bytes)
        current_hash = hashlib.sha256(current).hexdigest()
        snapshot_hash = hashlib.sha256(snapshot).hexdigest()
        if snapshot_hash != args.expected_snapshot:
            raise PublishError("snapshot_sha256_mismatch")
        if current_hash != args.expected_current:
            raise PublishError("current_sha256_mismatch")
        current_root, _ = destination_layout(current)
        next_root, _ = destination_layout(snapshot)
        if current_root.tag != next_root.tag:
            raise PublishError("snapshot_format_mismatch")
        status = "unchanged"
        if current != snapshot:
            backup_path = private_dir / f"previous-{current_hash}.xml"
            atomic_write(backup_path, current)
            atomic_write(args.target, snapshot, info)
            status = "published"
    return dict(status=status, previousSha256=current_hash, sha256=snapshot_hash)


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate and refresh an existing Yealink phonebook.")
    parser.add_argument("--source-url")
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--site-root", type=Path)
    parser.add_argument("--private-dir", type=Path)
    parser.add_argument("--max-bytes", type=int, default=DEFAULT_MAX_BYTES)
    parser.add_argument("--excel", type=Path)
    parser.add_argument("--sheet")
    parser.add_argument("--header-row", type=int, default=1)
    parser.add_argument("--name-column")
    parser.add_argument("--phone-column", action="append")
    parser.add_argument("--crm-xml", type=Path)
    parser.add_argument("--output-dir", type=Path)
    parser.add_argument("--candidate-source", choices=("crm", "excel"))
    parser.add_argument("--dual-ru-numbers", action="store_true")
    parser.add_argument("--snapshot", type=Path)
    parser.add_argument("--expected-current")
    parser.add_argument("--expected-snapshot")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--inspect", action="store_true", help="Identify the local file format without contacting CRM.")
    mode.add_argument("--publish", action="store_true", help="Replace the existing file after validation.")
    mode.add_argument("--compare", action="store_true", help="Compare a local XLSX, current book and local CRM export.")
    mode.add_argument("--apply-snapshot", action="store_true", help="Apply or restore exact local bytes pinned by both SHA-256 values.")
    args = parser.parse_args()
    source_args = (args.source_url, args.private_dir, args.site_root)
    comparison_args = (args.excel, args.sheet, args.name_column, args.phone_column, args.crm_xml,
                       args.output_dir, args.candidate_source)
    snapshot_args = (args.snapshot, args.expected_current, args.expected_snapshot)
    if args.compare and (not all(comparison_args) or not args.private_dir or not args.site_root or args.source_url):
        parser.error("--compare needs --excel, --sheet, --name-column, --phone-column, --crm-xml, --private-dir, --site-root, --output-dir and --candidate-source")
    if not args.compare and (any(comparison_args) or args.dual_ru_numbers or args.header_row != 1):
        parser.error("comparison inputs need --compare")
    if args.apply_snapshot and (not all(snapshot_args) or not args.private_dir or not args.site_root or args.source_url):
        parser.error("--apply-snapshot needs --private-dir, --site-root, --snapshot and both expected hashes")
    if not args.apply_snapshot and any(snapshot_args):
        parser.error("snapshot inputs need --apply-snapshot")
    if args.inspect and any(source_args):
        parser.error("--inspect accepts only --target and --max-bytes")
    if not (args.inspect or args.compare or args.apply_snapshot) and not all(source_args):
        parser.error("--source-url, --private-dir and --site-root are required outside --inspect")

    code = 0
    try:
        if args.inspect:
            result = inspect_destination(args.target, args.max_bytes)
            code = 1 if result["status"] == "unsupported" else 0
        elif args.compare:
            result = reconcile(args)
        elif args.apply_snapshot:
            result = apply_snapshot(args)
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
