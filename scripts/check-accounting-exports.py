"""Check joins in an in-memory database. Print only counts, never business values."""

import argparse
import sqlite3
from decimal import Decimal, InvalidOperation
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from zipfile import ZipFile

spec = spec_from_file_location("accounting_exports", Path(__file__).with_name("inspect-accounting-exports.py"))
source = module_from_spec(spec)
spec.loader.exec_module(source)


def rows_from(path):
    with ZipFile(path) as archive:
        strings = source.shared_strings(archive)
        for _, filename in source.workbook_sheets(archive):
            headers = {}
            for index, row in source.sheet_rows(archive, filename, strings):
                if index == 1:
                    headers = {column: value for column, value, _ in row}
                elif row:
                    yield {headers[column]: value for column, value, _ in row if column in headers}


def cents(value):
    amount = Decimal(value or "0") * 100
    if not amount.is_finite() or abs(amount) > 10**16:
        raise ValueError("Amount exceeds supported bounds")
    return int(amount.quantize(Decimal("1")))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("downloads", type=Path)
    files = parser.parse_args().downloads
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE accounts(code TEXT, company TEXT);
        CREATE TABLE opening(code TEXT);
        CREATE TABLE journal_lines(entry TEXT, company TEXT, journal TEXT, delta INTEGER);
    """)
    accounts = rows_from(files / "Account (account.account).xlsx")
    db.executemany("INSERT INTO accounts VALUES (?, ?)", ((row.get("Code"), row.get("Company")) for row in accounts))
    opening = rows_from(files / "Account (account.account) (2).xlsx")
    db.executemany("INSERT INTO opening VALUES (?)", ((row.get("Code"),) for row in opening))
    chart_count = db.execute("SELECT count(*) FROM accounts").fetchone()[0]
    duplicate_codes = db.execute("SELECT count(*) FROM (SELECT company,code FROM accounts GROUP BY company,code HAVING count(*)>1)").fetchone()[0]
    unique_joins = db.execute("SELECT count(*) FROM opening AS o WHERE (SELECT count(*) FROM accounts WHERE code=o.code)=1").fetchone()[0]
    opening_count = db.execute("SELECT count(*) FROM opening").fetchone()[0]
    print(f"Accounts {chart_count}, duplicate company/code combinations {duplicate_codes}. Opening-balance rows with an unambiguous code match {unique_joins} of {opening_count}.")

    missing = invalid = 0
    for row in rows_from(files / "Journal Item (account.move.line) (19).xlsx"):
        key = tuple(row.get(name, "") for name in ("Journal Entry", "Company", "Journal"))
        if not all(key):
            missing += 1
            continue
        try:
            delta = cents(row.get("Debit")) - cents(row.get("Credit"))
        except (InvalidOperation, ValueError):
            invalid += 1
            continue
        db.execute("INSERT INTO journal_lines VALUES (?, ?, ?, ?)", (*key, delta))
    rows, groups, unbalanced = db.execute("""
      SELECT sum(lines), count(*), sum(CASE WHEN net<>0 THEN 1 ELSE 0 END)
      FROM (SELECT count(*) lines, sum(delta) net FROM journal_lines GROUP BY entry, company, journal)
    """).fetchone()
    print(f"Largest journal export: {rows or 0} linked lines in {groups} journal-entry groups. {unbalanced or 0} groups have a nonzero debit/credit difference in this extract.")
    print(f"Lines with missing references {missing}, invalid amounts {invalid}. No source entries were posted.")


if __name__ == "__main__":
    main()
