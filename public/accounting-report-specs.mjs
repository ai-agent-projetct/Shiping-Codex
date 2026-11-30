const choices = (...values) => ({ choices: values });
const date = { type: 'date' };
const basis = { ...choices('Due Date', 'Invoice Date'), default: 'Due Date' };
const ageFilters = partner => ({
  to: ['As of', date],
  account: ['Account'],
  shipment: ['Shipment Type', choices('Import', 'Export')],
  partner: [partner],
  basis: ['Based On', basis],
  hbl: ['HBL Number'],
  job: ['Job Number'],
  agent: ['Sales Agent']
});
const voyageFilters={
  from:['Date From', date],to:['Date To', date],vessel:['Vessel'],voyage:['Voyage'],agent:['Sales Agent'],
  shipment:['Shipment Type',{...choices('Import','Export','All'),default:'All'}],
  basis:['Based On',{...choices('Arrival/Sailing Date','Job Date'),default:'Job Date'}]
};
export const voyageReportTypes=[
  'Invoice List (Outstanding Report)','Detention Collection Outstanding Report','Security Deposit Refund Report',
  'Profit & Loss Report (Vessel Voyage Wise)','Summary Profit & Loss Report (Vessel Voyage Wise)'
];

export const accountingReportSpecs = {
  aged_receivable: { title: 'Aged Receivable', side: 'receivable', filters: ageFilters('Customer') },
  aged_payable: { title: 'Aged Payable', side: 'payable', filters: ageFilters('Vendor') },
  customer_due_report: { title: 'Customer Due Report', side: 'receivable', exportLabel: 'XLSX', filters: {
    to: ['To Date', date],
    status: ['Status', choices('Overdue', 'Non Overdue')],
    basis: ['Invoice/Due Dates', basis],
    company: ['Company'],
    partner: ['Customer'],
    agent: ['Salesman']
  } },
  customer_statement_of_account: { title: 'Customer Statement Of Account', side: 'receivable', filters: {
    to: ['As of', date],
    basis: ['Based On', basis],
    shipment: ['Shipment Type', choices('Import', 'Export')],
    partner: ['Customer'],
    voyage: ['Voyage'],
    vessel: ['Vessel'],
    status: ['Payment State', choices('Not Paid', 'Partial', 'Paid')],
    agent: ['Sales Agent']
  } },
  balance_confirmation_report: { title: 'Balance Confirmation Report', side: 'both', exportLabel: 'Download', filters: {
    to: ['Date', date],
    partner: ['Partner'],
    company: ['Company']
  } },
  bank_ledger_report_detailed: { title: 'Bank Ledger Report', exportLabel: 'Download', filters: {
    from: ['Date From', date],
    to: ['Date To', date],
    account: ['Account']
  } },
  accounting_tax_report: { title: 'Tax Report', exportLabel: 'Download', filters: {
    from: ['Date From', date],
    to: ['Date To', date],
    partner: ['Partner']
  } },
  invoice_analysis: { title: 'Invoices Analysis', filters: {
    measure: ['Measures', { ...choices('Untaxed Total', 'Average Price', 'Product Quantity', 'Count'), default: 'Untaxed Total' }],
    group: ['Group By', { ...choices('Date', 'Due Date', 'Salesperson', 'Partner', 'Product Category', 'Status', 'Analytic Account', 'Company'), default: 'Date' }],
    status: ['Status', { ...choices('Posted', 'Draft', 'All'), default: 'Posted' }],
    from: ['From', date],
    to: ['To', date],
    partner: ['Partner'],
    company: ['Company'],
    sort: ['Sort', { ...choices('Ascending', 'Descending'), default: 'Ascending' }]
  } },
  product_margins: { title: 'Product Margins', related:true, submitLabel:'Open Margins', filters:{
    from:['From',date],to:['To',date],status:['Invoice State',{...choices('Paid','Open and Paid','Draft, Open and Paid'),default:'Open and Paid'}]
  } },
  accounting_principal_soa_report: { title:'Accounting: Principal SOA Report', related:true, exportLabel:'Download',filters:{
    ...voyageFilters
  } },
  invoices_list_vessel_voyage_wise: { title:'Invoices List: Vessel/Voyage wise', related:true, exportLabel:'Download', filters:{
    reportType:['Report Type',{...choices(...voyageReportTypes),default:voyageReportTypes[0]}],
    ...voyageFilters,partner:['Party Name'],status:['Invoice Status',{...choices('All','Draft','Posted'),default:'Posted'}],
    onlyPending:['Allows Pending Only',{type:'checkbox'}]
  } }
};
