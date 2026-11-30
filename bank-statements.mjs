import { recordFromRow } from './db.mjs';
import { parseCsv } from './public/logic.mjs';

const delimiters={'dot (.)':'.','comma (,)':',','semicolon (;)':';',tab:'\t',space:' '};
const separators={'dot (.)':'.','comma (,)':',',none:''};
const dateFormats={'YYYY-MM-DD':[0,1,2],'DD/MM/YYYY':[2,1,0],'MM/DD/YYYY':[2,0,1]};
const normalizedFormats={'%Y-%m-%d':'YYYY-MM-DD','%d/%m/%Y':'DD/MM/YYYY','%m/%d/%Y':'MM/DD/YYYY'};
const fail=(message,status=422)=>{throw Object.assign(Error(message),{status});};
const activeModels=(db,model)=>db.prepare('SELECT * FROM records WHERE model=? AND archived=0').all(model).map(recordFromRow);
const currencyCode=value=>String(value || '').trim().toUpperCase();
const isBank=record=>String(record.values.Type || '').toLowerCase()==='bank';
const journals=db=>activeModels(db,'journals').filter(isBank);
const rowColumns=['date','currency','cents','description','reference','partner'];

export function statementOptions(db) {
  return {
    journals:journals(db).map(({id,version,values})=>({id,version,name:values['Journal Name'],company:values.Company,currency:values.Currency})),
    mappings:activeModels(db,'statement_sheet_mappings').map(({id,version,values})=>({id,version,name:values.Name}))
  };
}

function statementDate(value,format) {
  const kind=normalizedFormats[format] || format;
  const order=dateFormats[kind];
  if(!order)fail('Use YYYY-MM-DD, DD/MM/YYYY or MM/DD/YYYY as the timestamp format.');
  if(!(kind==='YYYY-MM-DD'?/^\d{4}-\d{2}-\d{2}$/:/^\d{2}\/\d{2}\/\d{4}$/).test(value))fail('The date does not match the timestamp format.');
  const parts=value.split(kind==='YYYY-MM-DD'?'-':'/');
  const result=order.map(index=>parts[index]).join('-');
  const date=new Date(result+'T00:00:00Z');
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==result)fail('The date is invalid.');
  return result;
}

function statementCents(value,decimal,thousands) {
  const negative=value.startsWith('-'),unsigned=value.replace(/^[+-]/,'');
  const parts=decimal?unsigned.split(decimal):[unsigned];
  if(parts.length>2||parts.length===2&&!/^\d{1,2}$/.test(parts[1]))fail('Use an amount with at most two decimal places.');
  const groups=thousands?parts[0].split(thousands):[parts[0]];
  if(!groups.every((group,index)=>/^\d+$/.test(group)&&(groups.length===1||(!index?group.length<=3:group.length===3))))fail('The amount has invalid grouping or digits.');
  const amount=Number(groups.join(''));
  if(amount>1e9)fail('The amount exceeds the supported limit.');
  return (negative?-1:1)*(amount*100+Number((parts[1] || '').padEnd(2,'0')));
}

export function prepareStatement(db,input) {
  const journal=journals(db).find(row=>row.id===input.journalId);
  const mapping=activeModels(db,'statement_sheet_mappings').find(row=>row.id===input.mappingId);
  if(!journal||!mapping)fail('Select a Bank journal and a saved statement mapping.');
  if(journal.version!==input.journalVersion||mapping.version!==input.mappingVersion)fail('The journal or mapping changed. Reload and preview again.',409);
  if(typeof input.csv!=='string'||!input.csv.trim()||Buffer.byteLength(input.csv)>1024*1024||input.csv.includes('\uFFFD'))fail('Select a UTF-8 CSV file up to 1 MB.');
  const v=mapping.values, currency=currencyCode(journal.values.Currency);
  if(!/^[A-Z]{3}$/.test(currency))fail('Set a currency on the Bank journal.');
  const delimiter=delimiters[v.Delimiter || 'comma (,)'];
  const qualifier=v['Text qualifier'] || '"';
  if(!delimiter||!['"',"'"].includes(qualifier)||!['UTF-8','UTF-8 (with BOM)'].includes(v.Encoding || 'UTF-8'))fail('This import supports UTF-8 delimited files with a single or double quote qualifier.');
  const decimal=separators[v['Decimals Separator'] || 'dot (.)'];
  const thousands=separators[v['Thousands Separator'] || 'none'];
  if(decimal===undefined||thousands===undefined||decimal&&decimal===thousands)fail('Select distinct decimal and thousands separators.');
  if(v['Debit/credit column'])fail('Use a signed Amount Column or separate Debit and Credit columns.');
  const fields={date:v['Timestamp Column'],external_id:v['Unique transaction ID column'],currency:v['Currency Column'],
    amount:v['Amount Column'],debit:v['Debit amount column'],credit:v['Credit amount column'],description:v['Description Column'],reference:v['Reference Column'],partner:v['Partner Name Column']};
  if(!fields.date||!fields.external_id||(!fields.amount&&(!fields.debit||!fields.credit)))fail('Map Timestamp, Unique transaction ID and either Amount or both Debit and Credit columns.');
  let rows;
  const header=!v['File does not contain header line'];
  try {rows=parseCsv(input.csv,{delimiter,qualifier,header});}
  catch(error){fail(error.message);}
  if(rows.length>1500)fail('Import at most 1,500 transaction rows at a time.');
  for(const field of Object.values(fields).filter(Boolean))if(!Object.hasOwn(rows[0],String(field)))fail(`The mapped column "${field}" was not found.`);
  const existing=db.prepare('SELECT * FROM bank_statement_lines WHERE journal_id=? AND external_id=?'), ids=new Set();
  return rows.map((row,index)=>{
    try {
      const get=key=>String(fields[key]?row[fields[key]]:'').trim();
      const external_id=get('external_id');
      if(!external_id||external_id.length>160||ids.has(external_id))fail('Transaction IDs must be present and unique in the file.');
      ids.add(external_id);
      const date=statementDate(get('date'),String(v['Timestamp Format'] || '').trim());
      if(fields.currency&&currencyCode(get('currency'))!==currency)fail('The row currency must match the journal currency.');
      const amount=key=>statementCents(get(key)||'0',decimal,thousands);
      const debit=fields.amount?0:amount('debit'),credit=fields.amount?0:amount('credit');
      if(debit<0||credit<0||debit&&credit)fail('Separate Debit and Credit columns need one nonnegative amount per row.');
      const cents=fields.amount?amount('amount'):credit-debit;
      if(!cents)fail('The transaction amount must be nonzero.');
      const detail={external_id,date,currency,cents,description:get('description'),reference:get('reference'),partner:get('partner')};
      if(['description','reference','partner'].some(key=>detail[key].length>1000))fail('A statement detail exceeds 1,000 characters.');
      const saved=existing.get(journal.id,external_id);
      if(saved&&rowColumns.some(key=>saved[key]!==detail[key]))fail('The transaction ID already exists with different details.',409);
      return {...detail,duplicate:Boolean(saved)};
    } catch(error){fail(`Statement row ${index+(header?2:1)}: ${error.message}`,error.status);}
  });
}

export function saveStatement(db,input,user) {
  const rows=prepareStatement(db,input);
  const insert=db.prepare(`INSERT INTO bank_statement_lines(journal_id,external_id,date,currency,cents,description,reference,partner,imported_by,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`);
  const timestamp=new Date().toISOString();
  for(const row of rows.filter(value=>!value.duplicate))insert.run(input.journalId,row.external_id,row.date,row.currency,row.cents,row.description,row.reference,row.partner,user.id,timestamp);
  const skipped=rows.filter(row=>row.duplicate).length;
  return {imported:rows.length-skipped,skipped};
}

export function statementLines(db,{matched=false,page=1}={}) {
  const filter=matched?'IS NOT NULL':'IS NULL',offset=(page-1)*50;
  const total=db.prepare(`SELECT count(*) AS count FROM bank_statement_lines WHERE record_id ${filter}`).get().count;
  const rows=db.prepare(`SELECT s.*, json_extract(j.data,'$."Journal Name"') AS journal, r.number AS number, r.model AS model
    FROM bank_statement_lines s JOIN records j ON j.id=s.journal_id LEFT JOIN records r ON r.id=s.record_id
    WHERE s.record_id ${filter} ORDER BY s.date DESC,s.id DESC LIMIT 50 OFFSET ?`).all(offset);
  return {rows,total,page};
}

export function reconciliationCandidates(db,id) {
  const statement=db.prepare('SELECT * FROM bank_statement_lines WHERE id=?').get(id);
  if(!statement)fail('Statement transaction not found.',404);
  if(statement.record_id)fail('This statement line has already been matched.',409);
  const journal=journals(db).find(row=>row.id===statement.journal_id);
  if(!journal)fail('The statement journal is unavailable.');
  const name=journal.values['Journal Name'], company=journal.values.Company;
  const uniqueName=journals(db).filter(row=>row.values['Journal Name']===name).length===1;
  const occupied=new Set(db.prepare('SELECT record_id,line_index FROM bank_statement_lines WHERE record_id IS NOT NULL').all().map(row=>row.record_id+':'+row.line_index));
  const records=db.prepare(`SELECT * FROM records WHERE state='Posted' AND archived=0 AND model IN ('payments','vendor_payments','journal_entries')
    AND (json_extract(data,'$."Posted Journal ID"')=? OR json_extract(data,'$.Journal')=?)`).all(journal.id,name).map(recordFromRow);
  return records.flatMap(record=>{
    const v=record.values, journalId=v['Posted Journal ID'];
    if(journalId?journalId!==journal.id:!uniqueName||v.Journal!==name||company&&v.Company!==company)return [];
    return (v.lines?.['Journal Items'] || []).flatMap((line,index)=>{
      if(occupied.has(record.id+':'+index)||currencyCode(line.Currency || v.Currency)!==statement.currency)return [];
      const configured=String(journal.values['Default Account'] || '').trim();
      if(line.AccountType!=='cash'&&(!configured||configured!==line.Account&&configured!==line['Account Code']))return [];
      const amount=Math.round((Number(line.Debit)-Number(line.Credit))*100);
      return amount===statement.cents?[{recordId:record.id,index,model:record.model,number:record.number,date:line.Date,account:line.Account,version:record.version}]:[];
    });
  }).sort((a,b)=>Math.abs(Date.parse(a.date)-Date.parse(statement.date))-Math.abs(Date.parse(b.date)-Date.parse(statement.date))||a.recordId-b.recordId).slice(0,100);
}

export function matchStatement(db,id,input) {
  const match=reconciliationCandidates(db,id).find(line=>line.recordId===input.recordId&&line.index===input.index&&line.version===input.version);
  if(!match)fail('That posted line is no longer available for this match.',409);
  db.prepare('UPDATE bank_statement_lines SET record_id=?,line_index=? WHERE id=?').run(match.recordId,match.index,id);
  return match;
}
