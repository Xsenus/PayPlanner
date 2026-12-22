from contextlib import contextmanager, ExitStack, redirect_stdout
from io import StringIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from xml.etree import ElementTree as ET
from zipfile import ZipFile
import hashlib
import importlib.util
import json
import os
import stat
import sys
import tempfile
import unittest


spec = importlib.util.spec_from_file_location("phonebook", Path(__file__).with_name("publish-yealink-phonebook.py"))
phonebook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(phonebook)

SOURCE = "https://crm.example.test/api/contacts/phonebook/yealink"
ENTRY = '<Unit Name="Анна &amp; Партнёры" Phone1="71110000001" Phone2="71110000002" />'.encode()
SOURCE_BOOK = b'<YealinkIPPhoneBook><Title>CRM</Title><Menu Name="CRM">' + ENTRY + b'</Menu></YealinkIPPhoneBook>'
OLD_BOOK = b'<YealinkIPPhoneBook><Title>Office</Title><Menu Name="Office"><Unit Name="Old" Phone1="71110000003"/></Menu></YealinkIPPhoneBook>'
OLD_DIRECTORY = b'<YealinkIPPhoneDirectory><Title>Office</Title><DirectoryEntry><Name>Old</Name><Telephone>71110000003</Telephone></DirectoryEntry></YealinkIPPhoneDirectory>'


class PhonebookPublicationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.site = base / "site"
        self.site.mkdir()
        self.private = base / "private"
        self.private.mkdir(mode=0o700)
        token = self.private / "publisher-token"
        token.write_text("test-publisher-token\n", encoding="ascii")
        token.chmod(0o600)
        self.target = self.site / "RemotePhonebook.xml"
        self.target.write_bytes(OLD_BOOK)
        self.target.chmod(0o640)
        self.backup = self.private / "previous-book.xml"

    def execute(self, published=False, book=SOURCE_BOOK):
        with patch.object(phonebook, "fetch_export", return_value=book) as fetch:
            result = phonebook.run(SOURCE, self.target, self.private, self.site, published, 1024 * 1024)
            fetch.assert_called_once_with(SOURCE, "test-publisher-token", 1024 * 1024)
            return result

    def test_inspects_existing_book_without_reading_token_or_fetching(self):
        for data, expected_format in ((OLD_BOOK, "YealinkIPPhoneBook"), (OLD_DIRECTORY, "YealinkIPPhoneDirectory")):
            with self.subTest(expected_format=expected_format):
                self.target.write_bytes(data)
                original_mtime = self.target.stat().st_mtime_ns
                report = StringIO()
                with ExitStack() as context:
                    context.enter_context(patch.object(sys, "argv", ["publisher", "--inspect", "--target", str(self.target)]))
                    context.enter_context(patch.object(phonebook, "read_token", side_effect=AssertionError("must not read token")))
                    context.enter_context(patch.object(phonebook, "fetch_export", side_effect=AssertionError("must not contact CRM")))
                    context.enter_context(redirect_stdout(report))
                    self.assertEqual(phonebook.main(), 0)
                result = json.loads(report.getvalue())
                self.assertEqual(result["status"], "inspected")
                self.assertEqual(result["format"], expected_format)
                self.assertEqual(result["contacts"], 1)
                self.assertEqual(result["sha256"], hashlib.sha256(data).hexdigest())
                self.assertNotIn("71110000003", report.getvalue())
                self.assertEqual(self.target.read_bytes(), data)
                self.assertEqual(self.target.stat().st_mtime_ns, original_mtime)
                self.assertFalse(self.backup.exists())

    def test_identifies_workbook_contents_even_when_the_name_ends_in_xml(self):
        with ZipFile(self.target, "w") as workbook:
            workbook.writestr("[Content_Types].xml", "<Types/>")
            workbook.writestr("xl/workbook.xml", "<workbook/>")
        data = self.target.read_bytes()
        self.assertEqual(
            phonebook.inspect_destination(self.target, 4096),
            dict(status="unsupported", format="xlsx-package", sha256=hashlib.sha256(data).hexdigest()),
        )
        self.assertEqual(self.target.read_bytes(), data)

    def test_default_preflight_preserves_files(self):
        result = self.execute()
        self.assertEqual(result["status"], "checked")
        self.assertEqual(result["contacts"], 1)
        self.assertEqual((result["previousContacts"], result["added"], result["removed"]), (1, 1, 1))
        self.assertEqual(result["previousSha256"], hashlib.sha256(OLD_BOOK).hexdigest())
        self.assertEqual(self.target.read_bytes(), OLD_BOOK)
        self.assertFalse(self.backup.exists())
        self.assertFalse((self.private / "publish.lock").exists())

    def test_publishes_utf8_phones_and_preserves_menu_and_private_backup(self):
        result = self.execute(published=True)
        self.assertEqual(result["status"], "published")
        self.assertEqual(self.backup.read_bytes(), OLD_BOOK)
        repeated = self.execute(published=True)
        self.assertEqual(repeated["status"], "unchanged")
        self.assertEqual((repeated["previousContacts"], repeated["added"], repeated["removed"]), (1, 0, 0))
        self.assertEqual(repeated["previousSha256"], repeated["sha256"])
        self.assertEqual(repeated["sha256"], result["sha256"])
        self.assertEqual(self.backup.read_bytes(), OLD_BOOK)
        root = ET.fromstring(self.target.read_bytes())
        self.assertEqual(root.find("Title").text, "Office")
        menu = root.find("Menu")
        self.assertEqual(menu.attrib["Name"], "Office")
        self.assertEqual(menu[0].attrib,
                         {"Name": "Анна & Партнёры", "Phone1": "71110000001", "Phone2": "71110000002"})
        if os.name == "posix":
            self.assertEqual(stat.S_IMODE(self.target.stat().st_mode), 0o640)
            self.assertEqual(stat.S_IMODE(self.backup.stat().st_mode), 0o600)

    def test_keeps_directory_format_for_phones_using_directory_entries(self):
        self.target.write_bytes(OLD_DIRECTORY)
        result = self.execute(published=True)
        self.assertEqual(result["format"], "YealinkIPPhoneDirectory")
        self.assertEqual((result["previousContacts"], result["added"], result["removed"]), (1, 1, 1))
        root = ET.fromstring(self.target.read_bytes())
        self.assertEqual(root.find("Title").text, "Office")
        entry, = root.findall("DirectoryEntry")
        self.assertEqual(entry.find("Name").text, "Анна & Партнёры")
        self.assertEqual([phone.text for phone in entry.findall("Telephone")], ["71110000001", "71110000002"])
        self.assertEqual(self.backup.read_bytes(), OLD_DIRECTORY)

    def test_full_export_replaces_revoked_contacts_and_keeps_last_row(self):
        units = b"".join(f'<Unit Name="Contact {i}" Phone1="711100{i:05d}"/>'.encode() for i in range(2050))
        content = b'<YealinkIPPhoneBook><Menu Name="CRM">' + units + b'</Menu></YealinkIPPhoneBook>'
        result = self.execute(published=True, book=content)
        self.assertEqual(result["contacts"], 2050)
        menu = ET.fromstring(self.target.read_bytes()).find("Menu")
        self.assertEqual(len(menu), 2050)
        self.assertEqual(menu[-1].get("Name"), "Contact 2049")
        self.assertIsNone(menu.find("Unit[@Name='Old']"))
        emptied = self.execute(published=True, book=b'<YealinkIPPhoneBook><Menu Name="CRM"/></YealinkIPPhoneBook>')
        self.assertEqual(emptied["contacts"], 0)
        self.assertEqual((emptied["previousContacts"], emptied["added"], emptied["removed"]), (2050, 0, 2050))
        self.assertEqual(len(ET.fromstring(self.target.read_bytes()).find("Menu")), 0)

    def test_preflight_counts_duplicate_rows_without_reporting_contact_details(self):
        existing = b'<YealinkIPPhoneBook><Menu Name="Office">' + ENTRY * 2 + b'</Menu></YealinkIPPhoneBook>'
        self.target.write_bytes(existing)
        result = self.execute()

        self.assertEqual((result["contacts"], result["previousContacts"], result["added"], result["removed"]), (1, 2, 0, 1))
        self.assertNotIn("Партнёры", str(result))
        self.assertNotIn("71110000001", str(result))
        self.assertEqual(self.target.read_bytes(), existing)
        self.assertFalse(self.backup.exists())

    def test_refuses_excel_or_unknown_layout_before_replacement(self):
        for export, existing, error in (
            (SOURCE_BOOK, b"PK\x03\x04 XLSX", "destination_xml_invalid"),
            (SOURCE_BOOK, b'<YealinkIPPhoneBook><Menu Name="Office" URL="dept.xml"/></YealinkIPPhoneBook>',
             "destination_schema_unknown"),
            (b"<html>Sign in</html>", OLD_BOOK, "source_schema_unknown"),
            (b'<!DOCTYPE book><YealinkIPPhoneBook><Menu Name="CRM"/></YealinkIPPhoneBook>', OLD_BOOK,
             "source_xml_invalid"),
        ):
            with self.subTest(error=error):
                self.target.write_bytes(existing)
                with self.assertRaisesRegex(phonebook.PublishError, error):
                    self.execute(published=True, book=export)
                self.assertEqual(self.target.read_bytes(), existing)
                self.assertFalse(self.backup.exists())

    def test_an_unsupported_destination_never_requests_the_export(self):
        self.target.write_bytes(b"Not the book")
        with patch.object(phonebook, "fetch_export") as fetch:
            with self.assertRaisesRegex(phonebook.PublishError, "destination_xml_invalid"):
                phonebook.run(SOURCE, self.target, self.private, self.site, True, 4096)
        fetch.assert_not_called()
        self.assertEqual(self.target.read_bytes(), b"Not the book")
        self.assertFalse(self.backup.exists())

    def test_fetch_failure_and_concurrent_writer_leave_the_destination_intact(self):
        with patch.object(phonebook, "fetch_export", side_effect=phonebook.PublishError("source_http_404")):
            with self.assertRaisesRegex(phonebook.PublishError, "source_http_404"):
                phonebook.run(SOURCE, self.target, self.private, self.site, True, 4096)
        self.assertEqual(self.target.read_bytes(), OLD_BOOK)
        self.assertFalse(self.backup.exists())

        def update_during_fetch(*_arguments):
            self.target.write_bytes(OLD_DIRECTORY)
            return SOURCE_BOOK

        for publish in (False, True):
            with self.subTest(publish=publish):
                self.target.write_bytes(OLD_BOOK)
                with patch.object(phonebook, "fetch_export", side_effect=update_during_fetch):
                    with self.assertRaisesRegex(phonebook.PublishError, "destination_changed"):
                        phonebook.run(SOURCE, self.target, self.private, self.site, publish, 4096)
                self.assertEqual(self.target.read_bytes(), OLD_DIRECTORY)
                self.assertFalse(self.backup.exists())
                self.assertFalse(list(self.site.glob("*.tmp")))

    def test_rejects_public_token_directory_before_fetching(self):
        with patch.object(phonebook, "fetch_export") as fetch:
            with self.assertRaisesRegex(phonebook.PublishError, "private_directory_invalid"):
                phonebook.run(SOURCE, self.target, self.site, self.site, True, 4096)
        fetch.assert_not_called()
        self.assertEqual(self.target.read_bytes(), OLD_BOOK)

    def test_prevents_overlapping_publishes(self):
        with phonebook.publish_lock(self.private):
            with self.assertRaisesRegex(phonebook.PublishError, "publish_in_progress"):
                self.execute(published=True)
        self.assertEqual(self.target.read_bytes(), OLD_BOOK)


class ManualPhonebookTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.private = self.base / "private"
        self.private.mkdir(mode=0o700)
        self.site = self.base / "site"
        self.site.mkdir()
        self.target = self.site / "RemotePhonebook.xml"
        self.target.write_bytes(OLD_DIRECTORY)

    def snapshot_args(self, snapshot, expected_current, expected_snapshot):
        return ["--apply-snapshot", "--target", str(self.target), "--site-root", str(self.site),
                "--private-dir", str(self.private), "--snapshot", str(snapshot),
                "--expected-current", expected_current, "--expected-snapshot", expected_snapshot]

    def execute(self, args):
        stdout = StringIO()
        with (patch.object(sys, "argv", ["publisher", *args]), redirect_stdout(stdout),
              patch.object(phonebook, "fetch_export", side_effect=AssertionError("manual mode must stay offline"))):
            code = phonebook.main()
        return code, json.loads(stdout.getvalue())

    def test_compare_keeps_equivalent_formats_and_reports_clean_and_ambiguous_changes(self):
        before = [
            phonebook.contact_record("Анна", ["8 (912) 000-00-01"], "before:1"),
            phonebook.contact_record("Старое имя", ["89120000002"], "before:2"),
            phonebook.contact_record("Прежний", ["+79120000003"], "before:3"),
            phonebook.contact_record("Общий", ["+79120000004"], "before:4"),
            phonebook.contact_record("Общий", ["+79120000004"], "before:5"),
        ]
        after = [
            phonebook.contact_record("Анна", ["+79120000001"], "after:1"),
            phonebook.contact_record("Новое имя", ["+79120000002"], "after:2"),
            phonebook.contact_record("Новичок", ["+441000000001"], "after:3"),
            phonebook.contact_record("Общий", ["89120000004", "+79120000005"], "after:4"),
        ]
        result = phonebook.compare_contacts(before, after)
        self.assertEqual(result["matches"], [{"before": 0, "after": 0}])
        self.assertEqual(result["representationChanged"], result["matches"])
        self.assertEqual(result["changed"], [{"before": 1, "after": 1}])
        self.assertEqual(result["added"], [2])
        self.assertEqual(result["removed"], [2])
        self.assertEqual([row["before"] for row in result["ambiguous"]], [3, 4])
        self.assertEqual(result["lostPhones"], [{"before": 2, "keys": ["79120000003"]}])
        self.assertEqual(phonebook.duplicate_contacts(before)["identical"], [[3, 4]])
        self.assertEqual(phonebook.phone_key("00877"), "00877")
        self.assertNotEqual(phonebook.phone_key("+441000000001"), phonebook.phone_key("441000000001"))

    def test_compare_workbook_and_two_group_crm_export_without_overwriting_live_or_exposing_contacts(self):
        from openpyxl import Workbook

        current = OLD_DIRECTORY.replace(
            b"</DirectoryEntry></YealinkIPPhoneDirectory>",
            b"<Telephone>+79120000006</Telephone><Telephone>89120000007</Telephone></DirectoryEntry>"
            b"<DirectoryEntry><Name>Shared old</Name><Telephone>89120000006</Telephone></DirectoryEntry>"
            b"</YealinkIPPhoneDirectory>",
        )
        self.target.write_bytes(current)
        excel = self.private / "old.xlsx"
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Контакты"
        sheet.append(["Имя", "Рабочий", "Мобильный"])
        sheet.append(["Старый", 89120000003, None])
        sheet.append([None, None, None])
        sheet.append(["Анна & Партнёры", None, "+7 912 000 00 04"])
        workbook.save(excel)
        workbook.close()
        crm = self.private / "crm.xml"
        crm.write_text(
            '<YealinkIPPhoneBook><Title>CRM</Title><Menu Name="КЛИЕНТЫ">'
            '<Unit Name="Анна &amp; Партнёры" Phone1="79120000004"/></Menu><Menu Name="СТОРОННИЕ">'
            '<Unit Name="Добавленный" Phone1="123"/></Menu></YealinkIPPhoneBook>', encoding="utf-8",
        )
        output = self.private / "review"
        args = ["--compare", "--target", str(self.target), "--excel", str(excel), "--sheet", "Контакты",
                "--name-column", "Имя", "--phone-column", "Рабочий", "--phone-column", "Мобильный",
                "--crm-xml", str(crm), "--private-dir", str(self.private), "--site-root", str(self.site),
                "--output-dir", str(output), "--candidate-source", "crm", "--dual-ru-numbers"]
        code, report = self.execute(args)
        self.assertEqual(code, 0, report)
        self.assertEqual(report["counts"], dict(excel=2, current=2, crm=2, candidate=2))
        self.assertEqual(report["comparisons"]["currentToCandidate"]["removed"], 2)
        self.assertEqual(report["comparisons"]["currentToCandidate"]["lostPhones"], 2)
        self.assertEqual(report["comparisons"]["currentToCandidate"]["lostUniquePhones"], 3)
        self.assertNotIn("Анна", str(report))
        self.assertEqual(self.target.read_bytes(), current)
        self.assertEqual((output / "previous-book.xml").read_bytes(), current)
        candidate_data = (output / "candidate-book.xml").read_bytes()
        self.assertEqual(hashlib.sha256(candidate_data).hexdigest(), report["sha256"])
        candidate = ET.fromstring(candidate_data)
        self.assertEqual(candidate.findtext("Title"), "Office")
        self.assertEqual([item.text for item in candidate.findall("DirectoryEntry/Telephone")],
                         ["89120000004", "+79120000004", "123"])
        details = json.loads((output / "comparison.private.json").read_text(encoding="utf-8"))
        self.assertEqual(details["records"]["excel"][1]["location"], "excel:4")
        self.assertEqual(self.execute(args)[0], 1)
        self.assertEqual((output / "candidate-book.xml").read_bytes(), candidate_data)
        args[args.index("--output-dir") + 1] = str(self.site / "public-report")
        self.assertEqual(self.execute(args)[1]["error"], "comparison_output_must_be_inside_private_directory")
        self.assertFalse((self.site / "public-report").exists())
        args[args.index("--private-dir") + 1] = str(self.site)
        self.assertEqual(self.execute(args)[1]["error"], "private_directory_invalid")
        self.assertFalse((self.site / "public-report").exists())
        self.assertEqual(self.target.read_bytes(), current)

    def test_dual_numbers_fail_before_output_when_menu_contact_exceeds_six_slots(self):
        root, menu = phonebook.destination_layout(OLD_BOOK)
        row = phonebook.contact_record("Тест", [f"7912000000{i}" for i in range(4)], "excel:2")
        with self.assertRaisesRegex(phonebook.PublishError, "comparison_candidate_phone_slots_exceeded:excel:2"):
            phonebook.render_candidate(root, menu, [row], [], True)

    def test_snapshot_applies_exact_bytes_backs_up_and_restores_without_refetching(self):
        original = self.target.read_bytes()
        prepared = original.replace(b"Old", b"New")
        snapshot = self.private / "reviewed.xml"
        snapshot.write_bytes(prepared)
        old_hash = hashlib.sha256(original).hexdigest()
        new_hash = hashlib.sha256(prepared).hexdigest()
        code, result = self.execute(self.snapshot_args(snapshot, old_hash, new_hash))
        self.assertEqual(code, 0, result)
        self.assertEqual(self.target.read_bytes(), prepared)
        saved = self.private / f"previous-{old_hash}.xml"
        self.assertEqual(saved.read_bytes(), original)
        code, result = self.execute(self.snapshot_args(saved, new_hash, old_hash))
        self.assertEqual(code, 0, result)
        self.assertEqual(self.target.read_bytes(), original)

    def test_snapshot_outside_private_directory_is_rejected_before_publication(self):
        outside = self.site / "another.xml"
        outside.write_bytes(OLD_DIRECTORY)
        digest = hashlib.sha256(OLD_DIRECTORY).hexdigest()
        code, report = self.execute(self.snapshot_args(outside, digest, digest))
        self.assertEqual(code, 1)
        self.assertEqual(report["error"], "snapshot_or_target_outside_expected_directory")
        self.assertEqual(self.target.read_bytes(), OLD_DIRECTORY)
        self.assertEqual(list(self.private.glob("previous-*.xml")), [])

    def test_snapshot_refuses_drift_candidate_tampering_and_bad_format(self):
        old_hash = hashlib.sha256(OLD_DIRECTORY).hexdigest()
        snapshot = self.private / "reviewed.xml"
        snapshot.write_bytes(OLD_BOOK)
        next_hash = hashlib.sha256(OLD_BOOK).hexdigest()
        for current, candidate, error in (
            ("0" * 64, next_hash, "current_sha256_mismatch"),
            (old_hash, "0" * 64, "snapshot_sha256_mismatch"),
            (old_hash, next_hash, "snapshot_format_mismatch"),
        ):
            with self.subTest(error=error):
                self.assertEqual(self.execute(self.snapshot_args(snapshot, current, candidate))[1]["error"], error)
                self.assertEqual(self.target.read_bytes(), OLD_DIRECTORY)
                self.assertEqual(list(self.private.glob("previous-*.xml")), [])


class PhonebookDownloadTests(unittest.TestCase):
    def test_rejects_insecure_or_credential_bearing_urls(self):
        for url in (SOURCE.replace("https:", "http:"), SOURCE + "/secret", SOURCE + "?secret=x",
                    SOURCE.replace("crm.example.test", "u:p@crm.example.test")):
            with self.subTest(url=url), patch.object(phonebook, "build_opener") as opener:
                with self.assertRaisesRegex(phonebook.PublishError, "source_url_invalid"):
                    phonebook.fetch_export(url, "test-secret", 50)
                opener.assert_not_called()

    def test_sends_token_only_in_header_and_limits_response(self):
        response = Mock(status=200, headers=SimpleNamespace(get_content_type=lambda: "text/xml"))
        response.read.return_value = b"x" * 51

        @contextmanager
        def open_response(*args, **kwargs):
            yield response

        opener = Mock()
        opener.open.side_effect = open_response
        with patch.object(phonebook, "build_opener", return_value=opener) as create:
            with self.assertRaisesRegex(phonebook.PublishError, "source_too_large"):
                phonebook.fetch_export(SOURCE, "test-secret", 50)
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, SOURCE)
        self.assertEqual(request.get_header("X-phonebook-token"), "test-secret")
        response.read.assert_called_once_with(51)
        self.assertIsNone(create.call_args.args[0].redirect_request(None, None, 302, None, None, "https://other.test"))

    def test_http_failures_never_echo_the_remote_response(self):
        opener = Mock()
        opener.open.side_effect = HTTPError(SOURCE, 401, "sensitive remote error body", None, None)
        with patch.object(phonebook, "build_opener", return_value=opener):
            with self.assertRaisesRegex(phonebook.PublishError, "^source_http_401$"):
                phonebook.fetch_export(SOURCE, "test-secret", 50)


if __name__ == "__main__":
    unittest.main()
