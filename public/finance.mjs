export const financeSpecs={
  invoices:{kind:'invoice',party:'Customer',date:'Invoice Date',label:'Customer Invoice'},
  bills:{kind:'bill',party:'Vendor',date:'Bill Date',label:'Vendor Bill'},
  credit_notes:{kind:'credit_note',party:'Customer',date:'Invoice Date',label:'Customer Credit Note'},
  refunds:{kind:'refund',party:'Vendor',date:'Bill Date',label:'Vendor Credit Note'},
  receipts:{kind:'receipt',party:'Customer',date:'Invoice Date',label:'Customer Receipt'},
  vendor_receipts:{kind:'vendor_receipt',party:'Vendor',date:'Bill Date',label:'Vendor Receipt'},
  payments:{kind:'payment',party:'Customer',date:'Date',label:'Customer Payment',payment:true},
  vendor_payments:{kind:'vendor_payment',party:'Vendor',date:'Date',label:'Vendor Payment',payment:true}
};
export const isFinancialModel=model=>Object.hasOwn(financeSpecs,model);
export const isPaymentModel=model=>isFinancialModel(model) && !!financeSpecs[model].payment;
export const isDocumentModel=model=>isFinancialModel(model) && !financeSpecs[model].payment;
export const currencyOf=values=>String(values.Currency || values['Invoice Currency'] || values['Bill Currency'] || values['Refund Currency'] || values['Company Currency'] || '');
