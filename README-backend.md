# Local backend

Requires Node.js 24.15 or later. Run `npm ci` to install the pinned XML and XPath dependencies.

Run `npm start`, then open `http://localhost:4173`. First launch creates a separate local administrator and saves its generated password in `data/local-access.txt`. The source site's password is never used by this application. Keep the `data` directory private and out of source control.

Run `npm test` for integration checks. The tests create and remove their own temporary database. They never contact the source ERP. Windows execution restrictions may require allowing the checks to connect to their temporary loopback server.

## Persistence and security

The local database is `data/cargo.sqlite`, with SQLite WAL sidecars. Back up the whole data directory with the server stopped. Record saves, imports, conversions and audit events use transactions. Concurrent stale writes return 409 instead of overwriting a newer save. Restore archived records from the Archived filter and the record’s Restore button.

Sign-in uses scrypt password hashes and opaque HttpOnly SameSite cookies. Stored session tokens are hashed. Write requests require a session CSRF token and reject a foreign Origin. The server binds only to `127.0.0.1`, limits request sizes, checks module names against the catalog, and uses parameterized SQL. It is a local development server, not an Internet deployment.

## API

- `GET /api/session`, `POST /api/login` with `{email,password}`, `POST /api/logout`.
- `GET /api/catalog` returns the source-observation-based form catalog.
- `GET /api/records/:model?q=&state=&page=1&limit=80&archived=0`.
- `GET /api/records/:model/:id`.
- `POST /api/records/:model` with `{values}`.
- `PUT /api/records/:model/:id` with `{values,version}`.
- `POST /api/records/:model/:id/transition` with `{state,version,reason}`.
- `POST /api/records/:model/:id/archive` and `.../restore` with `{version}`.
- `POST /api/records/:model/:id/note` with `{body}`; `GET .../activity`.
- `GET /api/records/:model/:id/attachments`, `POST` the same path with `{name,type,data}` where data is base64; `GET /api/attachments/:id/download`.
- `POST /api/records/:model/:id/convert` with `{version}` converts approved bookings to an export job, once only.
- `GET /api/records/:model/export` returns a CSV with spreadsheet formula escaping.
- `POST /api/import/:model` with `{records:[values]}` imports 1–500 records atomically.
- `GET /api/reports` returns totals derived from local records.
- `GET /api/financial-reports/:kind` and `GET /api/operation-reports/:kind` return filtered, paginated reports and accept `format=csv`.
- `GET /api/financial-reports/journal_sales`, `journal_purchases`, `journal_bank_cash` and `journal_miscellaneous` include company and journal filters and links to the originating local records.
- `/api/records/opening_balance_of_chart_of_account` uses the same records as `/api/records/chart_of_accounts`, with opening-balance list and export columns.
- `GET /api/bank-statements/options` lists active Bank journals and file mappings. `POST .../preview` validates a UTF-8 delimited file and returns a sample. `POST .../import` stores new rows atomically.
- `GET /api/bank-statements/lines?matched=0` lists statement transactions. `GET .../lines/:id/candidates` lists eligible posted bank lines. `POST .../lines/:id/match` and `.../undo` update the link and record it in the journal entry’s activity.
- `POST /api/accounting-workflows/:model/:id/:action` runs a versioned deposit, cheque, transfer or principal summary action. Deposit and cheque actions that post a journal respect the posting lock.
- `GET /api/edi/options` returns active XML templates. `POST /api/edi/tree` inspects a sample’s unique paths. `POST /api/edi/preview` and `POST /api/edi/import` validate and import mapped shipment records. The request includes `templateId`, `templateVersion` and `xml`.
- `POST /api/json-specifications/preview` and `POST /api/json-specifications/import` accept `{json}` and use the existing Product JSON Specification fields.
- `GET /api/operation-reports/container_lines` and `GET /api/operation-reports/repair_jobs` list the saved child lines. `POST /api/container-lines` adds an active container to a job using its id, model and current version.
- `GET /api/references` returns the local lookup data used by record forms.
- `POST /api/maintenance/checklist` loads inspection lines from the local request type and checklist, preserving supplied inspection results.
- `POST /api/tariffs/match` with `{kind:'buy'|'sell',values:bookingDraft}` returns matching Approved local rates and exclusion reasons.
- `POST /api/tariffs/apply` with `{kind,values:bookingDraft,selection:[matchKey]}` rechecks current rates and returns a priced draft. It does not persist the booking.
- `GET /api/charge-assignment/options` returns available vessels, voyages and tariffs. `POST /api/charge-assignment/preview` previews matching jobs and reasons for exclusions. `POST /api/charge-assignment/apply` rechecks job and tariff versions and saves all selected changes in one transaction.

All write requests other than sign-in need `Content-Type: application/json` and `X-CSRF-Token` from the session response. All API routes other than session and sign-in require authentication. Business values use readable field names. Line tables are arrays in `values.lines[tableTitle]`.

## Verified local rules and remaining parity

Charges, document lines, repair costs and container TEU values are recomputed on the server. Currency calculations use rounded integer minor units; quantities accept up to six decimals. Excessively large amounts are rejected instead of silently losing precision. Invoices, bills, credit notes, vendor refunds, customer receipts and vendor receipts are line-based documents. Local posting requires a party, effective date and positive lines. Bills debit expense/input tax and credit payable; invoices debit receivable and credit revenue/output tax. Credit notes and vendor refunds reverse their respective directions. Captured customer/vendor receipts remain line documents; they do not settle another document.

Customer and vendor payments use Amount and Send/Receive. They require an existing local Cash or Bank journal, matching currency and the Manual method. A journal's Default Account is used if present. The fallback ledger account is `Cash / [Journal]`. Receive debits that account and credits receivable or payable. Send reverses those sides. Payments record ledger entries. Invoice settlement, bank instructions, internal transfers and withholding are outside the verified workflow.

Register PDC on a posted invoice or bill to reserve the cheque amount against its available balance. The local cheque passes through Registered and Deposited. Mark Cleared posts one linked payment and reduces the document balance. Returned and bounced cheques release their reservation. Direct payments still need a separate settlement workflow. Clearing is an accounting action in the local app.

Security Deposit requires a same-company cash or bank journal with a chart account and a designated deposit asset or liability. Confirming a Manual deposit posts a balanced receipt or payment. Cheque deposits remain Confirmed until clearing. Transfer to Bank records movement of a received cash balance between chart accounts, and Refund posts a partial or full reversal. Each action links the corresponding journal entry.

An active Automatic Transfer rule allocates posted company and currency balances from configured income, expense or equity accounts into destination accounts. The user selects a date inside the period to create a balanced reviewable journal draft. One draft is generated per rule and period. The recurring posting schedule remains unimplemented. Principal SOA Summary counts posted documents with explicit job and principal links, grouped by shipment direction, company and currency. Margin, commissions and detention adjustments require source allocation rules.

All financial posting produces balanced `values.lines['Journal Items']` rows with Account, Debit, Credit, Currency, Date, Label and AccountType. Partner is attached only to the receivable/payable row. Currency is retained and reports must keep currencies separate; no exchange-rate conversion is inferred. Numeric tax percentages from 0–100 are supported; complex/named tax calculations are rejected. Posted financial records cannot be edited, archived or reset to Draft. These local rules are tested; they are not proof of parity with the source ERP's accounting automation.

Chart of Accounts preserves leading zeros and validates account-code uniqueness within each company. Manual journal posting resolves known account codes or names and records their reporting classification. A matched account with a company, currency or archive conflict blocks posting. Opening Balance of Chart of Account edits the shared accounts and stores debit or credit drafts. A separate balanced Journal Entry records opening amounts in the ledger.

An administrator can use Lock Dates to block local posting through a date across the workspace. The check and posting run in the same database transaction. Clearing the date reopens posting dates. Updates are versioned and recorded in activity history.

Statement Sheet Mappings store format and column choices. The importer supports UTF-8, up to 1 MB and 1,500 rows, with YYYY-MM-DD, DD/MM/YYYY or MM/DD/YYYY dates. Map a stable transaction ID and a signed amount or both bank debit and credit. A positive signed amount means money received. Duplicate IDs with identical data are skipped. Conflicting IDs or invalid rows reject the batch. Reconciliation links a statement row to a single existing posted bank line with the same journal, currency and signed amount. The local Bank and Cash journal list displays a matching number. Links are reversible and independent of the posted amounts. Reconciliation Models currently save setup rules for review. Automatic matching rules, partial allocations, adjustments, foreign exchange and invoice settlement remain unverified.

The catalog supplies allowed states and transitions. An approved booking can create an export job. Notes and status changes are audited. Imports are atomic. The app does not send emails, connect to a bank, transmit EDI, or change records in the source ERP.

For XML EDI, create an EDI Template under Administration → Freight Masters. Choose XML mode and a destination model. Set Comman Xpath to the repeating record path and Record Key XPath to a unique reference relative to each record. Configure Namespace Prefixes as a JSON object if the XML uses namespaces. Template Maps accepts destination fields, XPath or constant values, and optional destination tables with a Row XPath. Open Tree lists paths from a sample file. Active templates are required for import. A repeated key with the same mapped values is skipped. If the values differ, the batch is rejected. Uploaded files are limited to 1 MB. The supported XPath expressions use element, attribute and text steps with optional numeric positions. Partner-specific schema validation, XSD application and the original discrepancy mapping rules require source fixtures.

Attachments are database-backed with a 5 MB limit. Allowed types are PDF, PNG, JPEG, TXT, CSV, XLSX and DOCX. Filename, media type and basic file signatures are checked; downloads require authentication and use attachment disposition with nosniff. This is not antivirus scanning. Catalog entries marked menu-only reject mutations rather than pretending an uninspected module works.

Local tariffs retain the captured nested Slabs row structure. Normal Per Shipment uses one unqualified rate row; Normal Per Container matches size, commodity and empty/HAZ flags. Matching checks currency, inclusive dates and configured route/operation/carrier/company constraints. No exchange conversion is performed. Ambiguous rows, Slab thresholds, commissions and transhipment semantics are excluded rather than guessed. Repeated selected rates update their existing provenance-marked charge row, buy/sell rates merge on the same group, and manual rows remain separate. Prices are copied only after explicit selection and remain a draft until the booking is saved. The source calculation engine was not recovered; these bounded local rules are not a parity claim.

`schema.mysql.sql` is a MySQL target schema only. No MySQL service or runtime adapter is installed or tested. Switching databases requires an adapter and migration work. Production accounting, tax localization, granular roles, integrations, high availability, and deployment hardening remain outside this local backend's verified scope.
