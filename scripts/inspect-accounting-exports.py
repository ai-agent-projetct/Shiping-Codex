"""Read accounting export structure without persisting any source cell values."""

import argparse
import hashlib
import json
import posixpath
import re
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path
from zipfile import ZipFile

MAIN = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"

EXPORTS = {
    "Companies (res.company)", "Incoterms (account.incoterms)",
    "Account Finance Report (account.finance.report)", "Account Cash Rounding (account.cash.rounding)",
    "Product Category (product.category)", "Chart Of Account Sequence (account.type.sequence)",
    "Bank Statement Import Sheet Mapping (account.statement.import.sheet.mapping)", "Fiscal Year (account.fiscal.year)",
    "Account Group (account.group)", "Currency (res.currency)", "Journal (account.journal)", "Tax (account.tax)",
    "Preset to create journal entries during a invoices and payments matching (account.reconcile.model)",
    "Bank Accounts (res.partner.bank)", "Bank (res.bank)", "Accounting Principal SOA Summary (account.principal.soa.summary)",
    "PDC Payment (pdc.payment)", "Security Deposit (security.deposit)", "Industry (res.partner.industry)",
    "Partner Title (res.partner.title)", "ResPartner (res.partner)", "Sailing Schedule (freight.schedule)",
    "Country Group (res.country.group) (1)", "Country state (res.country.state) (2)",
    "Country state (res.country.state) (1)", "Country (res.country) (1)",
}
for stem, copies in {
    "Account (account.account)": 2, "Journal Item (account.move.line)": 19,
    "Account Automatic Transfer (account.transfer.config)": 1,
    "Journal Entry (account.move)": 4, "Product Template (product.template)": 1,
    "Payments (account.payment)": 1,
}.items():
    EXPORTS.update([stem, *(f"{stem} ({n})" for n in range(1, copies + 1))])


def xml_text(element):
    return "".join(node.text or "" for node in element.iter(MAIN + "t"))


def workbook_sheets(archive):
    workbook = ET.fromstring(archive.read("xl/workbook.xml"))
    rels = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
    paths = {}
    for relation in rels:
        if relation.attrib.get("TargetMode") == "External":
            continue
        target = relation.attrib["Target"]
        paths[relation.attrib["Id"]] = target.lstrip("/") if target.startswith("/") else posixpath.normpath("xl/" + target)
    for sheet in workbook.iter(MAIN + "sheet"):
        yield sheet.attrib["name"], paths[sheet.attrib[REL + "id"]]


def shared_strings(archive):
    if "xl/sharedStrings.xml" not in archive.namelist():
        return []
    with archive.open("xl/sharedStrings.xml") as stream:
        return [xml_text(node) for _, node in ET.iterparse(stream, events=("end",)) if node.tag == MAIN + "si"]


def sheet_rows(archive, filename, strings):
    with archive.open(filename) as stream:
        for _, row in ET.iterparse(stream, events=("end",)):
            if row.tag != MAIN + "row":
                continue
            entries = []
            for cell in row.findall(MAIN + "c"):
                ref = re.match("[A-Z]+", cell.attrib.get("r", ""))
                if not ref:
                    continue
                kind = cell.attrib.get("t", "n")
                raw = cell.findtext(MAIN + "v")
                value = strings[int(raw)] if raw is not None and kind == "s" else xml_text(cell) if kind == "inlineStr" else raw
                if value is not None and value != "":
                    entries.append((ref[0], value, "formula" if cell.find(MAIN + "f") is not None else kind))
            yield int(row.attrib.get("r", "0")), entries
            row.clear()


ENUM_HEADERS = {"Type", "Status", "Tax Type", "Tax Scope", "Payment Status", "Frequency", "State", "Deposit Type", "Based On", "Rounding Method", "Shipment Type"}
ENUM_STEMS = {"Account (account.account)", "Journal (account.journal)", "Tax (account.tax)", "Account Automatic Transfer (account.transfer.config)", "Journal Entry (account.move)", "Security Deposit (security.deposit)", "PDC Payment (pdc.payment)", "Accounting Principal SOA Summary (account.principal.soa.summary)", "Account Cash Rounding (account.cash.rounding)"}


def profile(path):
    sheets = []
    fingerprint = hashlib.sha256()
    model = re.sub(r" \(\d+\)$", "", path.stem)
    with ZipFile(path) as archive:
        strings = shared_strings(archive)
        for sheet, filename in workbook_sheets(archive):
            headers, counts = {}, {}
            categories = {}
            data_rows = 0
            for index, row in sheet_rows(archive, filename, strings):
                fingerprint.update(json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n")
                if index == 1:
                    headers = {col: val for col, val, _ in row}
                    counts = {col: Counter() for col in headers}
                    if model in ENUM_STEMS:
                        categories = {col: Counter() for col, name in headers.items() if name in ENUM_HEADERS}
                elif row:
                    data_rows += 1
                    for col, value, kind in row:
                        if col in counts:
                            counts[col][kind] += 1
                        if col in categories and kind in ("s", "inlineStr", "str") and len(value) <= 80:
                            categories[col][value] += 1
            sheets.append({
                "sheet": sheet, "rows": data_rows,
                "columns": [{"column": col, "header": name, "populated": sum(counts[col].values()), "types": dict(counts[col])} for col, name in headers.items()],
                "choices": {headers[col]: sorted(values) for col, values in categories.items() if 0 < len(values) <= 30},
            })
    return sheets, fingerprint.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("downloads", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    files = []
    duplicates = {}
    for stem in sorted(EXPORTS):
        path = args.downloads / (stem + ".xlsx")
        if path.is_file():
            sheets, fingerprint = profile(path)
            files.append({"file": path.name, "sheets": sheets})
            duplicates.setdefault(fingerprint, []).append(path.name)
    summary = {"files": files, "duplicateExports": [paths for paths in duplicates.values() if len(paths) > 1], "missing": sorted(name + ".xlsx" for name in EXPORTS if not (args.downloads / (name + ".xlsx")).is_file())}
    args.output.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Read {len(files)} workbooks, {sum(len(file['sheets']) for file in files)} sheets and {sum(sheet['rows'] for file in files for sheet in file['sheets']):,} rows.")
    print(f"Missing or unreadable paths: {len(summary['missing'])}")


if __name__ == "__main__":
    main()
