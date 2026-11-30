import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeRecords } from '../server.mjs';
import { renderCollection } from '../public/views.mjs';

const record = (model, journal, currency, total, state = 'Draft') => ({model, state, values:{Journal:journal, Currency:currency, Total:total}});

test('financial reports never merge currencies, journals or invoice/bill types', () => {
  const report = summarizeRecords([
    record('invoices', 'Export invoices', 'PKR', '100.10'),
    record('invoices', 'Export invoices', 'PKR', '0.20'),
    record('invoices', 'Export invoices', 'PKR', '50.25', 'Posted'),
    record('invoices', 'Export invoices', 'USD', '10.00'),
    record('invoices', 'Import invoices', 'PKR', '200.00'),
    record('bills', 'Export invoices', 'PKR', '300.00'),
    record('credit_notes', 'Export invoices', 'PKR', '5.00'),
    record('invoices', '', '', '7.00'),
    {model:'bookings', state:'Draft', values:{Total:999999}}
  ]);
  assert.equal(report.records, 9);
  assert.equal(report.invoices, 8);
  assert.equal(report.journals.length, 6);
  assert.equal(report.postedTotal, undefined);
  assert.equal(report.draftTotal, undefined);
  const exportPkr = report.journals.find(g => g.model === 'invoices' && g.journal === 'Export invoices' && g.currency === 'PKR');
  assert.equal(exportPkr.draftTotal, 100.30);
  assert.equal(exportPkr.postedTotal, 50.25);
  assert.equal(exportPkr.draftCount, 2);
  assert.equal(exportPkr.postedCount, 1);
  assert.equal(report.journals.find(g => g.currency === 'USD').draftTotal, 10);
  assert.equal(report.journals.find(g => g.model === 'bills').draftTotal, 300);
  assert.equal(report.journals.find(g => g.journal === 'Import invoices').draftTotal, 200);
  assert.equal(report.journals.find(g => g.currency === 'Unspecified').draftTotal, 7);
});

test('dashboard prints the currency of each journal and escapes names', () => {
  const report = summarizeRecords([
    record('invoices', '<img src=x onerror=alert(1)>', 'USD', '10.00'),
    record('invoices', 'Export invoices', 'PKR', '100.00')
  ]);
  const html = renderCollection({model:'accounting_dashboard', def:{}, report, catalog:{models:{invoices:{title:'Invoices'}}}});
  assert.match(html, /10\.00 USD/);
  assert.match(html, /100\.00 PKR/);
  assert.doesNotMatch(html, /10\.00 Rs\./);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img/);
});
