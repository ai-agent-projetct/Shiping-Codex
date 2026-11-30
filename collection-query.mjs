const valueFields={'Client':'Customer','Shipment Date':'Job Date'};
const numberFields=['Number','Job ID','Pre Booking Number'];
function fieldSql(field,def) {
  if(numberFields.includes(field))return {sql:'number',params:[]};
  if(['State','Status'].includes(field) && def.states?.length)return {sql:'state',params:[]};
  return {sql:'json_extract(data,?)',params:['$.'+JSON.stringify(valueFields[field] || field)]};
}
export function collectionQuery(model,def,params,user,principalOnly=false) {
  const where=['model=?','archived=?'],args=[model,params.get('archived')==='1'?1:0];
  if(principalOnly)where.push(`(',' || lower(replace(replace(replace(replace(coalesce(json_extract(data,'$."Party Types"'),''),' ',''),'"',''),'[',''),']','')) || ',') LIKE '%,principal,%'`);
  const escapeLike=value=>'%'+value.slice(0,500).replace(/[\\%_]/g,'\\$&')+'%';
  if(params.get('state')) {where.push('state=?');args.push(params.get('state'));}
  if(params.get('q')) {where.push("(number LIKE ? ESCAPE '\\' OR data LIKE ? ESCAPE '\\')");args.push(escapeLike(params.get('q')),escapeLike(params.get('q')));}
  const fields=new Set([...(def.columns || []),...(def.sections || []).flatMap(s=>s.fields)]);
  if(fields.has(params.get('field')) && params.get('contains')) {
    const field=fieldSql(params.get('field'),def);
    where.push(field.sql+" LIKE ? ESCAPE '\\'");
    args.push(...field.params,escapeLike(params.get('contains')));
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
