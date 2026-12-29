"""Check the actual JS writer with independent Python ZIP and XML readers."""

from base64 import b64decode
from io import BytesIO
from json import dumps
from pathlib import Path
from subprocess import PIPE, run
from unittest import TestCase, main
from xml.etree import ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
BRIDGE = """
import { readFileSync } from 'node:fs';
import { encode } from './desktop/host/documents.mjs';
const [kind, data] = JSON.parse(readFileSync(0, 'utf8'));
process.stdout.write(encode(kind, data).toString('base64'));
"""
NS = "http://schemas.openxmlformats.org/"
W = "{" + NS + "wordprocessingml/2006/main}"
S = "{" + NS + "spreadsheetml/2006/main}"


def generate(kind, text):
    child = run(
        ["node", "--input-type=module", "-e", BRIDGE],
        cwd=ROOT,
        input=dumps([kind, text]).encode(),
        check=True,
        stdout=PIPE,
        timeout=15,
    )
    return b64decode(child.stdout, validate=True)


class CheckDocuments(TestCase):
    def package(self, kind, text, names):
        blob = generate(kind, text)
        with ZipFile(BytesIO(blob)) as archive:
            self.assertIsNone(archive.testzip())
            parts = ["[Content_Types].xml", "_rels/.rels", *names]
            self.assertCountEqual(archive.namelist(), parts)
            xml = {name: ET.fromstring(archive.read(name)) for name in parts}
            self.assertEqual(xml["_rels/.rels"][0].get("Target"), names[0])
            for name in parts:
                if name.endswith(".rels"):
                    for link in xml[name]:
                        self.assertIsNone(link.get("TargetMode"))
                        self.assertNotIn(":", link.get("Target"))
            return xml

    def test_windows_note(self):
        self.assertEqual(
            generate("note", "小狐娘\r\n复核\n编号"), "小狐娘\r\n复核\r\n编号".encode("utf-8-sig")
        )

    def test_word_paragraphs_and_whitespace(self):
        text = "周报\n进展\t<已完成> & 备份\n\n  待确认  🦊"
        doc = self.package("word", text, ["word/document.xml"])["word/document.xml"]
        paragraphs = doc.findall(f"{W}body/{W}p")
        actual = [
            "".join(
                "\t" if item.tag == W + "tab" else (item.text or "")
                for item in para.iter()
                if item.tag in (W + "t", W + "tab")
            )
            for para in paragraphs
        ]
        self.assertEqual(actual, text.split("\n"))
        self.assertIsNotNone(paragraphs[0].find(f"{W}r/{W}rPr/{W}b"))

    def spreadsheet(self, rows):
        parts = ["xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/worksheets/sheet1.xml"]
        doc = self.package("sheet", "\n".join("\t".join(row) for row in rows), parts)
        self.assertEqual(doc[parts[1]][0].get("Target"), "worksheets/sheet1.xml")
        sheet = doc[parts[2]]
        self.assertEqual(sheet.findall(".//" + S + "f"), [])
        found = []
        for i, row in enumerate(sheet.findall(f"{S}sheetData/{S}row"), 1):
            cells = []
            for j, cell in enumerate(row):
                self.assertEqual(cell.get("r"), f"{chr(65 + j)}{i}")
                self.assertEqual(cell.get("t"), "inlineStr")
                cells.append(cell.find(f"{S}is/{S}t").text or "")
            found.append(cells)
        self.assertEqual(found, rows)
        return sheet

    def test_literal_sheet(self):
        rows = [["编号", "事项", "预算"], ["001", "<&> 🦊", "=1+1"], ["002", "甲,乙|丙", ""]]
        sheet = self.spreadsheet(rows)
        self.assertEqual(sheet.find(S + "autoFilter").get("ref"), "A1:C3")
        self.assertEqual(sheet.find(".//" + S + "pane").get("topLeftCell"), "A2")
        single = self.spreadsheet([["一行"]])
        self.assertIsNone(single.find(S + "autoFilter"))

    def test_maximum_grid(self):
        rows = [[f"{i}.{j}" for j in range(16)] for i in range(100)]
        sheet = self.spreadsheet(rows)
        self.assertEqual(sheet.find(S + "autoFilter").get("ref"), "A1:P100")


if __name__ == "__main__":
    main()
