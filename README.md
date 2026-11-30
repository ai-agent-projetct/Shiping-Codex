# Cargo ERP

Cargo ERP is a local shipping agency workspace built with Node.js, browser JavaScript and SQLite. Its shared interface follows the inspected SearatesERP staging layout, including the 200 px application sidebar, module icons, compact controls and record forms.

## Start on Windows

Use Node.js 24.15 or later and run `npm ci` from a fresh checkout. Open [Start-CargoERP.cmd](Start-CargoERP.cmd) or run `node server.mjs --port 4174`, then open [Cargo ERP](http://127.0.0.1:4174/). The first run generates a local administrator password in `data/local-access.txt`. The database is `data/cargo.sqlite`. Close the server before backing up the full `data` folder.

## Workflows to try

| Area | Entry point |
| --- | --- |
| Booking | Create a pre-booking and add parties, vessel, containers and charges. Apply rates from approved tariff cards, change status and convert an approved booking to a job. Use Reporting → CRO Reports to filter and export release records. |
| Operations | Open Sea Export or Sea Import to work with job tabs, routing, milestones and containers. Use Container Lines to add a registered container to a job with a matching principal. Import EDI validates XML against an active template and saves mapped records. Charge Assignment previews and applies supported rates across selected jobs. |
| Documents | Use **Documents** on a saved booking, job or manifest. The internal preview uses saved values and can be printed or saved as PDF through the browser. |
| Maintenance and repair | Create request types and checklists under Configuration. Load a checklist into a maintenance request, record inspection results and create a linked repair request. The Repair Jobs list opens the request that owns each saved job line. |
| Accounting | Create accounts by company, edit draft opening balances and post invoices, bills, credit notes or receipts. Register a post-dated cheque from a posted invoice or bill. In Accounting, record deposits and refunds, clear cheques, generate a transfer journal draft or build a Principal SOA Summary. Reporting includes Aged Receivable, Aged Payable, Customer Due, Customer Statement of Account, Balance Confirmation, detailed Bank Ledger, Tax Report and Invoices Analysis with XLSX export. |
| Contacts | Use Configuration to manage Contact Tags, Contact Titles and Industries, or open the shared country and bank masters. |
| Discuss | Open a local channel, read or star messages, and use a record’s activity history for notes, follows and scheduled activities. |
| Administration | Open Companies & Users to create a one-time invitation, manage access groups, and inspect menu and model access. Under Manage, configure mail servers and email templates. |
| Apps and payments | Open Apps to see the bundled modules. Calendar and Schedules can be installed or disabled through the workspace. In Accounting → Configuration → Payment Acquirers, set wire instructions or run a test on a local posted invoice. |

`npm test` runs the regression and integration suite. It starts temporary loopback servers and uses isolated databases.

## Coverage and dependencies

Chrome opened all 178 distinct local destinations without load errors or placeholders. Individual staging report calculations, commercial provider integrations, and permission policies still need comparison with authorized source evidence.

The local access groups are Administrator, Agency User and Read-only User. Company selections on user profiles are descriptive fields. The MySQL file is a schema reference. SQLite is the running database.

## Mail setup

With the default loopback mail settings, templates can queue messages into the local mailbox. For external SMTP, IMAP or POP, set `CARGO_MAIL_ALLOWED_HOSTS` to the approved comma-separated server hostnames before starting the app. For a username and password, set the password in a `CARGO_MAIL_…` environment variable and enter the variable’s name in Credential key. For SMTP certificate authentication, provide the certificate and key in environment variables using the credential prefix followed by `_CERT` and `_KEY`. Configure and test each mail server from Administration. External mail is sent when the administrator selects Send on a queued message. Fetch Now polls the selected mailbox and records new messages by their provider message IDs. Configured Inbox message delivery routes copies to matching local users. [SMTP transport reference](https://nodemailer.com/smtp) · [IMAP connection reference](https://imapflow.com/docs/api/imapflow-client/)

See the [178-destination smoke test](evidence/navigation-smoke-test.json), [accounting schema fixture](evidence/accounting-export-schema.json) and [backend detail](README-backend.md).
