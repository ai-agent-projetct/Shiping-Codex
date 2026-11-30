import { readFileSync } from 'node:fs';
import { transaction } from './db.mjs';

const keys = {
  contacts:['Name'],vendors:['Name'],ports:['Code','Port Name'],incoterms:['Code','Name'],
  container_registry:['Container Number','Size/Type'],vessel:['Vessel Name'],carriers:['Name'],
  maintenance:['Subjects'],schedules:['Vessel','Voyage Number'],bookings:['Origin','Destination'],
  export_jobs:['Origin','Destination'],import_jobs:['Origin','Destination'],countries:['Country Name','Country Code'],
  cities:['Name','City Name'],container_type:['Code'],commodity:['Name','Code'],journals:['Journal Name','Type','Currency','Default Account','Company'],
  products:['Product Name'],charge_master:['Product Name'],bank_accounts:['Account Number'],manifest:['Doc #','Tran #'],
  request_type:['Name'],maintenance_team:['Team Name'],repair_activity:['Activity Name'],container_activity:['Name','Code'],
  chart_of_accounts:['Code','Account Name','Type','Company','Security Deposit Account'],invoice_terms_condition:['Name','Content'],
  banks:['Name'],analytic_accounts:['Analytic Account'],contact_tags:['Tag Name'],
  contact_titles:['Title'],contact_industries:['Name']
};

export function referenceChoices(db,models) {
  const result={};
  for (const [model,fields] of Object.entries(keys)) {
    if (!models[model] || models[model].coverage==='menu-only') continue;
    result[model]=db.prepare('SELECT id,number,data FROM records WHERE model=? AND archived=0 ORDER BY id').all(model).map(row=>{
      const source=JSON.parse(row.data);
      const values=Object.fromEntries(fields.filter(key=>source[key]!=null).map(key=>[key,source[key]]));
      if (['export_jobs','import_jobs'].includes(model) && source.lines?.['Container Detail']) {
        values.lines={'Container Detail':source.lines['Container Detail'].map(r=>({Container:r.Container}))};
      }
      return {id:row.id,number:row.number,values};
    });
  }
  return result;
}

export function installReferenceData(db) {
  db.exec('CREATE TABLE IF NOT EXISTS reference_versions(name TEXT PRIMARY KEY)');
  const stamp='countries-incoterms-2026-11';
  if(db.prepare('SELECT 1 FROM reference_versions WHERE name=?').get(stamp))return;
  const read=name=>JSON.parse(readFileSync(new URL('./evidence/'+name+'.json',import.meta.url),'utf8'));
  const countries=read('country-codes'),terms=read('incoterms');
  transaction(db,()=>{
    const put=db.prepare('INSERT INTO records(model,number,state,data,created_at,updated_at) VALUES(?,?,?,?,?,?)');
    const now=new Date().toISOString();
    function seed(model,codeKey,values) {
      const existing=new Set(db.prepare('SELECT data FROM records WHERE model=?').all(model).map(r=>JSON.parse(r.data)[codeKey]));
      for(const row of values) if(!existing.has(row[codeKey]))put.run(model,row[codeKey],'Active',JSON.stringify(row),now,now);
    }
    seed('countries','Country Code',countries.map(([name,alpha2,alpha3,numeric])=>({'Country Name':name,'Country Code':alpha2,'Country Code (3-letter)':alpha3,'Country Code (numeric)':numeric})));
    seed('incoterms','Code',terms.map(([Code,Name])=>({Code,Name})));
    db.prepare('INSERT INTO reference_versions VALUES(?)').run(stamp);
  });
}
