const types=Object.freeze({
  'Bank and Cash':'asset',
  'Current Assets':'asset',
  'Current Liabilities':'liability',
  'Current Year Earnings':'equity',
  Depreciation:'expense',
  Equity:'equity',
  Expenses:'expense',
  'Fixed Assets':'asset',
  Income:'income',
  'Non-current Liabilities':'liability',
  'Other Income':'income',
  Payable:'payable',
  Receivable:'receivable'
});
const text=value=>typeof value==='string' || typeof value==='number'?String(value).trim():'';
function fail(message,status=422){throw Object.assign(Error(message),{status});}
export const chartType=type=>Object.hasOwn(types,type)?types[type]:'';
export const chartAccountLabel=values=>`${values.Code} - ${values['Account Name']}`;

export function validateAccount(db,values,recordId) {
  for(const field of ['Code','Account Name','Company','Type']) {
    const value=text(values[field]);
    if(!value || value.length>250)fail(`Enter a valid ${field}.`);
    values[field]=value;
  }
  if(!chartType(values.Type))fail('Select an account type from the chart.');
  const currency=text(values['Account Currency']).toUpperCase();
  if(currency&&!/^[A-Z]{3}$/.test(currency))fail('Account Currency must be a three-letter currency code.');
  values['Account Currency']=currency;
  const duplicate=db.prepare(`SELECT id FROM records WHERE model='chart_of_accounts' AND id<>? AND
    trim(json_extract(data,'$.Code'))=? COLLATE NOCASE AND trim(json_extract(data,'$.Company'))=? COLLATE NOCASE`)
    .get(recordId || 0,values.Code,values.Company);
  if(duplicate)fail('This company already has an account with that code.',409);
  return values;
}

export function resolvePostingAccount(accounts,reference,company,currency) {
  const given=text(reference), scope=text(company).toLowerCase();
  const candidate=accounts.filter(({values})=>[values.Code,values['Account Name'],chartAccountLabel(values)].some(label=>text(label).toLowerCase()===given.toLowerCase()));
  if(!candidate.length)return null;
  const scoped=scope?candidate.filter(({values})=>text(values.Company).toLowerCase()===scope):candidate;
  if(scoped.length!==1)fail(scoped.length?'Select the company and full account code.':'The selected account belongs to another company.');
  const account=scoped[0];
  if(account.archived)fail('The selected account is archived.');
  const code=text(account.values['Account Currency']);
  if(code && code!==currency)fail('The journal currency differs from the selected account currency.');
  return {Account:chartAccountLabel(account.values),AccountType:chartType(account.values.Type),'Account Code':account.values.Code,'Account Company':account.values.Company};
}
