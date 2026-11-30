import { filterType, normalizeListFilters } from './public/list-filters.mjs';

const valueFields={'Client':'Customer','Shipment Date':'Job Date'};
const numberFields=['Number','Job ID','Pre Booking Number'];
const escapeLike=value=>'%'+value.slice(0,500).replace(/[\\%_]/g,'\\$&')+'%';

function fieldSql(field,def) {
  if(numberFields.includes(field))return {sql:'number',params:[]};
  if(['State','Status'].includes(field) && def.states?.length)return {sql:'state',params:[]};
  return {sql:'json_extract(data,?)',params:['$.'+JSON.stringify(valueFields[field] || field)]};
}

const comparisons = { eq:'=', ne:'<>', gt:'>', lt:'<', gte:'>=', lte:'<=' };

function customFilterSql(def, {field,operator,value,end}, args) {
  const { sql, params } = fieldSql(field,def);
  const type = filterType(def,field);
  const text = `NULLIF(trim(CAST(${sql} AS TEXT)),'')`;
  args.push(...params);
  if (operator==='set' || operator==='unset') return text+(operator==='set'?' IS NOT NULL':' IS NULL');
  if (operator==='contains' || operator==='excludes') {
    args.push(escapeLike(value));
    return `COALESCE(${text},'') ${operator==='excludes'?'NOT ':''}LIKE ? ESCAPE '\\'`;
  }
  const representation = type==='date' ? `substr(${text},1,10)`
    : type==='datetime-local' ? `replace(substr(${text},1,16),' ','T')`
    : `COALESCE(${text},'') COLLATE NOCASE`;
  args.push(value);
  if (operator==='between') {
    args.push(end);
    return representation+' BETWEEN ? AND ?';
  }
  return representation+' '+comparisons[operator]+' ?';
}

export function collectionQuery(model,def,params,user,principalOnly=false) {
  const where=['model=?','archived=?'],args=[model,params.get('archived')==='1'?1:0];
  if(principalOnly)where.push(`(',' || lower(replace(replace(replace(replace(coalesce(json_extract(data,'$."Party Types"'),''),' ',''),'"',''),'[',''),']','')) || ',') LIKE '%,principal,%'`);
  if(params.get('state')) {where.push('state=?');args.push(params.get('state'));}
  if(params.get('q')) {where.push("(number LIKE ? ESCAPE '\\' OR data LIKE ? ESCAPE '\\')");args.push(escapeLike(params.get('q')),escapeLike(params.get('q')));}
  const fields=new Set([...(def.columns || []),...(def.sections || []).flatMap(s=>s.fields)]);
  if(fields.has(params.get('field')) && params.get('contains')) {
    const field=fieldSql(params.get('field'),def);
    where.push(field.sql+" LIKE ? ESCAPE '\\'");
    args.push(...field.params,escapeLike(params.get('contains')));
  }
  if (params.has('conditions')) {
    let conditions;
    try {
      conditions=normalizeListFilters(def,JSON.parse(params.get('conditions')));
    } catch (error) {
      const message=error instanceof SyntaxError ? 'Filter conditions must be a JSON array.' : error.message;
      throw Object.assign(Error(message),{status:422});
    }
    if (conditions.length) where.push('('+conditions.map(condition=>customFilterSql(def,condition,args)).join(' OR ')+')');
  }
  if(model==='bookings') {
    if(params.get('preset')==='Open Bookings') where.push("state NOT IN ('Cancelled','Expired','Rejected')");
    if(params.get('preset')==='My Bookings') {where.push("(json_extract(data,'$.\"Sales Agent\"')=? OR json_extract(data,'$.\"Booking Approver\"')=?)");args.push(user.name,user.name);}
    if(params.get('preset')==='Current Month') where.push("substr(json_extract(data,'$.Date'),1,7)=strftime('%Y-%m','now','localtime')");
  }
  const selected=params.get('ids');
  if(selected) {
    const raw=selected.split(',');
    if(raw.length>500 || raw.some(id=>!/^\d+$/.test(id))) throw Object.assign(Error('Choose up to 500 record numbers.'),{status:422});
    where.push('id IN ('+raw.map(()=>'?').join(',')+')');args.push(...raw.map(Number));
  }
  const sort=params.get('sort');
  const order=fields.has(sort)?fieldSql(sort,def):{sql:'id',params:[]};
  const direction=fields.has(sort) && params.get('direction')==='asc'?'ASC':'DESC';
  return {where:where.join(' AND '),args,order:order.sql+' COLLATE NOCASE '+direction+', id DESC',orderArgs:order.params};
}
